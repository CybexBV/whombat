/**
 * The cards of a pilot room on the phone (docs/design-handoff/home-room/, its phone width): Right now with its
 * actions, the room's lights with their switches, a timeline of what happened, and the room's loading, empty and
 * unreachable states. They draw the shared view (`@whombat/client/home-box-app`) and send nothing themselves: every
 * press goes to `RoomPilotSection`, which asks Home.
 */
import type {
  RoomActivityRow,
  RoomChoiceKind,
  RoomLightView,
  RoomPilotView,
  RoomWords,
} from '@whombat/client/home-box-app';
import { chartShadows } from '@whombat/tokens';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import {
  Armchair,
  ArrowRight,
  ChevronRight,
  Clock3,
  ClockPlus,
  Play,
  Power,
  RefreshCw,
  WifiOff,
} from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import {
  ACTIVITY_ICONS,
  LIGHT_ICONS,
  PILOT_TARGET,
  PilotActions,
  PilotButton,
  PilotEyebrow,
  PilotMark,
} from './roomPilotParts';

/** A card of the room. */
function Card({ children, lit = false }: { children: ReactNode; lit?: boolean }) {
  const theme = useTheme();
  return (
    <View
      style={{
        backgroundColor: theme.colors.sf,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: theme.radii.card,
        overflow: 'hidden',
      }}
    >
      <View
        style={{
          paddingHorizontal: 16,
          paddingVertical: 10,
          backgroundColor: lit ? tint(theme.room.roomWall, 0.1) : 'transparent',
        }}
      >
        {children}
      </View>
    </View>
  );
}

/** What a review's busy step is called: the light, the choice and, for Turn on or Turn off apart, which one. */
export function reviewStep(target: string, kind: RoomChoiceKind, on?: boolean): string {
  return `review:${target}:${kind}${on === undefined ? '' : on ? ':on' : ':off'}`;
}

/**
 * Right now: the light's name and what it reads, why, until when, then the actions Home offers for it now, each
 * named with the light. A light waiting for a reading, offline or unexplained offers only Check again; one Home can set
 * without knowing what it reads offers Turn on and Turn off, each its own choice.
 */
export function RightNow({
  light,
  compact = false,
  w,
  busy,
  onChoose,
  onCheck,
}: {
  light: RoomLightView;
  compact?: boolean;
  w: RoomWords;
  busy: string | null;
  onChoose: (kind: RoomChoiceKind, on?: boolean) => void;
  onCheck: () => void;
}) {
  const theme = useTheme();
  const lit = light.power === 'on';
  const stepOf = (kind: RoomChoiceKind, on?: boolean) => busy === reviewStep(light.target, kind, on);
  const named = (label: string) => `${label} · ${light.name}`;
  const actions = [
    light.set ? (
      <PilotButton
        key="set"
        label={light.set.label}
        spoken={named(light.set.label)}
        icon={Power}
        kind="primary"
        grow
        busy={stepOf('set')}
        disabled={busy !== null}
        onPress={() => onChoose('set')}
      />
    ) : null,
    ...light.turn.map((turn) => (
      <PilotButton
        key={turn.on ? 'on' : 'off'}
        label={turn.label}
        spoken={named(turn.label)}
        icon={Power}
        kind="primary"
        grow
        busy={stepOf('set', turn.on)}
        disabled={busy !== null}
        onPress={() => onChoose('set', turn.on)}
      />
    )),
    light.resume ? (
      <PilotButton
        key="resume"
        label={w.act.resume}
        spoken={named(w.act.resume)}
        icon={Play}
        grow
        busy={stepOf('resume')}
        disabled={busy !== null}
        onPress={() => onChoose('resume')}
      />
    ) : null,
    light.extend ? (
      <PilotButton
        key="extend"
        label={w.act.extend}
        spoken={named(w.act.extend)}
        icon={ClockPlus}
        grow
        busy={stepOf('extend')}
        disabled={busy !== null}
        onPress={() => onChoose('extend')}
      />
    ) : null,
    light.check ? (
      <PilotButton
        key="check"
        label={w.act.check}
        icon={RefreshCw}
        grow
        busy={busy === 'check'}
        disabled={busy !== null}
        onPress={onCheck}
      />
    ) : null,
  ].filter(Boolean);
  return (
    <Card lit={lit}>
      <View style={{ paddingVertical: compact ? 6 : 8 }}>
        <PilotEyebrow
          icon={LIGHT_ICONS[light.glyph]}
          text={w.rightNow}
          color={lit ? theme.colors.warnText : theme.colors.mut}
        />
        <Text
          size={23}
          weight={700}
          lh={1.15}
          tracking={-0.02}
          accessibilityRole="header"
          style={{ marginTop: 10, marginBottom: 6 }}
        >
          {`${light.name} · ${light.value}`}
        </Text>
        <Text size={15} lh={1.45} color={theme.colors.ink2}>
          {light.why}
        </Text>
        {light.end ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16 }}>
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <Clock3 size={17} color={theme.colors.ink2} strokeWidth={1.75} />
            </View>
            <Text size={15} weight={600} lh={1.4} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
              {light.end}
            </Text>
          </View>
        ) : null}
        {actions.length ? <PilotActions>{actions}</PilotActions> : null}
      </View>
    </Card>
  );
}

/** Lights: each light's picture, name (which shows it in Right now), line and value, and its switch when Home allows. */
export function LightsCard({
  view,
  w,
  busy,
  onFocus,
  onSwitch,
}: {
  view: RoomPilotView;
  w: RoomWords;
  busy: string | null;
  onFocus: (light: RoomLightView) => void;
  onSwitch: (light: RoomLightView) => void;
}) {
  const theme = useTheme();
  return (
    <Card>
      <CardHead
        title={w.lights}
        right={
          <Text size={14.5} color={theme.colors.mut}>
            {view.count}
          </Text>
        }
      />
      {view.lights.map((light, i) => {
        const focused = light.target === view.focus?.target;
        return (
          <View
            key={light.target}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 9,
              paddingVertical: 9,
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <PilotMark icon={LIGHT_ICONS[light.glyph]} tone={light.power === 'on' ? 'lit' : null} />
            <View style={{ flex: 1, minWidth: 0 }}>
              {focused ? (
                <Text size={15.5} weight={600} lh={1.35}>
                  {light.name}
                </Text>
              ) : (
                <Touchable
                  accessibilityRole="button"
                  accessibilityLabel={light.name}
                  feedback="wash"
                  ringRadius={theme.radii.small}
                  onPress={() => onFocus(light)}
                  style={{
                    minHeight: PILOT_TARGET,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                    alignSelf: 'flex-start',
                    maxWidth: '100%',
                  }}
                >
                  <Text size={15.5} weight={600} lh={1.35} style={{ flexShrink: 1 }}>
                    {light.name}
                  </Text>
                  <ChevronRight size={14} color={theme.colors.mut} strokeWidth={1.9} />
                </Touchable>
              )}
              {light.detail ? (
                <Text size={14} lh={1.4} color={theme.colors.mut} style={{ marginTop: focused ? 2 : -8 }}>
                  {light.detail}
                </Text>
              ) : null}
            </View>
            <Text size={14} weight={500} mono lh={1.4}>
              {light.value}
            </Text>
            {light.set ? (
              <LightSwitch light={light} busy={busy !== null} onPress={() => onSwitch(light)} />
            ) : null}
          </View>
        );
      })}
    </Card>
  );
}

/** A light's switch: it shows what the light reads; a tap opens Home's review of the change, never sends at once. */
function LightSwitch({ light, busy, onPress }: { light: RoomLightView; busy: boolean; onPress: () => void }) {
  const theme = useTheme();
  const on = light.power === 'on';
  return (
    <Touchable
      accessibilityRole="switch"
      accessibilityLabel={light.name}
      accessibilityHint={light.detail ?? undefined}
      accessibilityState={{ checked: on, busy }}
      disabled={busy}
      feedback="none"
      ringRadius={theme.radii.pill}
      onPress={onPress}
      style={{
        width: PILOT_TARGET,
        minHeight: PILOT_TARGET,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: theme.radii.pill,
      }}
    >
      <View
        style={{
          width: 42,
          padding: 3,
          borderRadius: theme.radii.pill,
          backgroundColor: on ? theme.chart.chart2 : theme.colors.line2,
          alignItems: on ? 'flex-end' : 'flex-start',
        }}
      >
        <View
          style={{
            width: 18,
            height: 18,
            borderRadius: theme.radii.pill,
            backgroundColor: theme.colors.knob,
            boxShadow: chartShadows.segmentLift,
          }}
        />
      </View>
    </Touchable>
  );
}

function CardHead({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        columnGap: 8,
        rowGap: 2,
        minHeight: 44,
        marginBottom: 4,
      }}
    >
      <Text size={19} weight={700} lh={1.15} tracking={-0.01} accessibilityRole="header">
        {title}
      </Text>
      {right ?? null}
    </View>
  );
}

/** Recent activity (its first rows and See all) or a day of Activity: what happened, newest first. */
export function Timeline({
  title,
  date = null,
  rows,
  roomy = false,
  w,
  onAll,
  onResults,
}: {
  title: string;
  date?: string | null;
  rows: readonly RoomActivityRow[];
  roomy?: boolean;
  w: RoomWords;
  onAll?: () => void;
  onResults: () => void;
}) {
  const theme = useTheme();
  const right = onAll ? (
    <PilotButton label={w.seeAll} icon={ArrowRight} kind="bare" after onPress={onAll} />
  ) : date ? (
    <Text size={14.5} color={theme.colors.mut}>
      {date}
    </Text>
  ) : null;
  return (
    <Card>
      <CardHead title={title} right={right} />
      {rows.length ? (
        rows.map((row, i) => (
          <ActivityLine
            key={row.key}
            row={row}
            last={i === rows.length - 1}
            roomy={roomy}
            w={w}
            onResults={onResults}
          />
        ))
      ) : (
        <Text size={15} lh={1.45} color={theme.colors.mut} style={{ marginTop: 4, marginBottom: 12 }}>
          {w.noActivity}
        </Text>
      )}
    </Card>
  );
}

function ActivityLine({
  row,
  last,
  roomy,
  w,
  onResults,
}: {
  row: RoomActivityRow;
  last: boolean;
  roomy: boolean;
  w: RoomWords;
  onResults: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 12,
        paddingTop: 9,
        paddingBottom: roomy ? 20 : 13,
      }}
    >
      {last ? null : (
        <View
          style={{
            position: 'absolute',
            left: 18,
            top: 46,
            bottom: 0,
            width: 1,
            backgroundColor: theme.colors.line2,
          }}
        />
      )}
      <PilotMark icon={ACTIVITY_ICONS[row.glyph]} tone={row.tone} round />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View accessible accessibilityLabel={[row.title, row.time, row.detail].filter(Boolean).join(', ')}>
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              columnGap: 8,
            }}
          >
            <Text size={15.5} weight={600} lh={1.35} style={{ flexShrink: 1 }}>
              {row.title}
            </Text>
            <Text size={12.5} mono lh={1.4} color={theme.colors.mut}>
              {row.time}
            </Text>
          </View>
          <Text size={roomy ? 15 : 14.5} lh={1.45} color={theme.colors.mut} style={{ marginTop: 2 }}>
            {row.detail}
          </Text>
        </View>
        {row.results ? (
          <PilotButton label={w.viewResults} icon={ChevronRight} kind="bare" after onPress={onResults} />
        ) : null}
      </View>
    </View>
  );
}

/** The room while it is read, when it has no lights yet, or when Home can't be reached (with Try again). */
export function StateCard({
  problem,
  w,
  busy,
  onRetry,
}: {
  problem: 'loading' | 'empty' | 'error';
  w: RoomWords;
  busy: boolean;
  onRetry: () => void;
}) {
  const theme = useTheme();
  const [icon, title, line] =
    problem === 'loading'
      ? [RefreshCw, w.state.loading, null]
      : problem === 'empty'
        ? [Armchair, w.state.emptyTitle, w.state.emptyLine]
        : [WifiOff, w.state.errorTitle, w.state.errorLine];
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        alignItems: 'center',
        gap: 12,
        paddingVertical: 32,
        paddingHorizontal: 20,
        backgroundColor: theme.colors.sf,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: theme.radii.card,
      }}
    >
      <PilotMark icon={icon} size={40} />
      <Text size={19} weight={700} lh={1.2} accessibilityRole="header" style={{ textAlign: 'center' }}>
        {title}
      </Text>
      {line ? (
        <Text size={15} lh={1.45} color={theme.colors.ink2} style={{ textAlign: 'center' }}>
          {line}
        </Text>
      ) : null}
      {problem === 'error' ? (
        <PilotButton label={w.act.retry} icon={RefreshCw} disabled={busy} onPress={onRetry} />
      ) : null}
    </View>
  );
}

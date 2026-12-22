/**
 * What the climate page (Home API 2.57) and the water page (2.58) start with on the phone: the rooms with how warm they
 * are, which way each floor runs and where a changeover is, stopping all watering, each program's next start and each
 * place in the garden; and, in the details, who moves each valve and how the rehearsal compares with what happened.
 * While Home rehearses every line says what it would do. Everything words and decides comes from
 * `@whombat/client/home-box-app` (`workflowsReady.ts`).
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_CLIMATE_STEP_C,
  type HomeClimateCircuitView,
  type HomeClimateCompareView,
  type HomeClimateOwnerView,
  type HomeClimateRoomView,
  type HomeWaterPlanView,
  type HomeWaterZoneView,
  type HomeWorkflowControlView,
  type HomeWorkflowReadyWords,
  type HomeWorkflowsWords,
  homeAppErrorText,
  homeClimateTarget,
  homeClimateTargetInput,
  homeClimateTargetLengths,
  homeWorkflowRequest,
} from '@whombat/client/home-box-app';
import type { useHomeWorkflowsPart } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useAppNavigation } from '../../navigation/appNavigation';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import {
  Check,
  Circle,
  CircleAlert,
  CircleDot,
  Clock3,
  Droplets,
  RefreshCw,
  Thermometer,
  WavesLadder,
  WifiOff,
} from '../../ui/icons';
import { ChoiceRow, NoteLine, PartHeading, workflowTone } from './HomeWorkflowsParts';
import {
  HouseholdActions,
  HouseholdButton,
  HouseholdCard,
  HouseholdMark,
  HouseholdNoticeView,
  HouseholdQuiet,
  HouseholdRowView,
  HouseholdSheet,
  HouseholdStepper,
  HouseholdText,
  useShownSheet,
} from './householdParts';

type PartRead = ReturnType<typeof useHomeWorkflowsPart>;
type ControlInput = NonNullable<ReturnType<typeof homeClimateTargetInput>>;

/** How a part's read stands when there is nothing of it to draw; null once there is. */
export function ReadState({
  w,
  read,
  empty,
  none,
  o,
}: {
  w: HomeWorkflowsWords;
  read: Pick<PartRead, 'loading' | 'error' | 'unreadable' | 'readAgain' | 'pages'>;
  empty: string;
  none: boolean;
  o: HomeViewOptions;
}) {
  if (read.unreadable || read.error)
    return (
      <HouseholdNoticeView
        icon={read.unreadable ? CircleAlert : WifiOff}
        tone="warn"
        text={read.unreadable ? w.unreadable : homeAppErrorText(read.error, o)}
        action={{ label: w.readAgain, icon: RefreshCw, onPress: read.readAgain }}
      />
    );
  if (read.loading) return <HouseholdQuiet text={w.loading} />;
  return read.pages && none ? <HouseholdQuiet text={empty} /> : null;
}

/* Rooms ----------------------------------------------------------------------------------------------------------- */

/** One room a row: how warm it is, large, what it goes to and what happens about it; a tap makes it warmer or cooler. */
export function ClimateRooms({
  w,
  r,
  read,
  rooms,
  simulated,
  on,
  box,
  sending,
  onSend,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  read: PartRead;
  rooms: readonly HomeClimateRoomView[];
  simulated: boolean;
  /** The rehearsal (or the real thing) is switched on. */
  on: boolean;
  box: string;
  sending: boolean;
  onSend: (label: string, input: ControlInput) => Promise<boolean>;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const navigation = useAppNavigation();
  const [open, setOpen] = useState<HomeClimateRoomView | null>(null);
  return (
    <HouseholdCard title={w.parts.comfort}>
      <View testID="climate-rooms">
        {simulated ? <NoteLine text={on ? r.rooms.lead : r.rooms.off} /> : null}
        <ReadState w={w} read={read} empty={w.partEmpty.comfort} none={!rooms.length} o={o} />
        {rooms.map((room, i) => {
          const below = [room.target, room.from].filter(Boolean).join(' · ');
          const change = room.change;
          return (
            <View
              key={room.key}
              testID={`climate-room-${room.zone}`}
              style={{
                paddingVertical: 14,
                gap: 8,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <View
                accessible
                accessibilityLabel={[room.name, room.temperature, room.state, below].join(', ')}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text size={15.5} weight={600} lh={1.4}>
                    {room.name}
                  </Text>
                  <Text
                    size={14.5}
                    lh={1.4}
                    color={room.tone === 'warn' ? theme.colors.warnText : theme.colors.mut}
                    style={{ marginTop: 3 }}
                  >
                    {room.state}
                  </Text>
                  <Text size={14} lh={1.4} color={theme.colors.mut} style={{ marginTop: 2 }}>
                    {below}
                  </Text>
                </View>
                <Text
                  size={room.known ? 22 : 14.5}
                  weight={room.known ? 600 : 400}
                  lh={1.25}
                  color={room.known ? theme.colors.ink : theme.colors.mut}
                  style={{ flexShrink: 0, maxWidth: '45%' }}
                >
                  {room.temperature}
                </Text>
              </View>
              {change?.by === 'here' && on ? (
                <HouseholdActions top={0}>
                  <HouseholdButton
                    label={r.rooms.change}
                    spoken={fillWords(r.rooms.changeOf, { room: room.name })}
                    disabled={sending}
                    onPress={() => setOpen(room)}
                  />
                </HouseholdActions>
              ) : change?.by === 'thermostat' ? (
                <HouseholdActions top={0}>
                  <HouseholdButton
                    label={r.rooms.onThermostat}
                    spoken={`${r.rooms.onThermostat} · ${room.name}`}
                    onPress={() =>
                      navigation.navigate('HomeDevice', {
                        device: change.device,
                        back: w.families.climate,
                        homeBox: box,
                      })
                    }
                  />
                </HouseholdActions>
              ) : null}
            </View>
          );
        })}
      </View>
      <RoomSheet
        w={w}
        r={r}
        room={open}
        simulated={simulated}
        now={read.now}
        sending={sending}
        onClose={() => setOpen(null)}
        onSend={async (label, input) => {
          if (await onSend(label, input)) setOpen(null);
        }}
        o={o}
      />
    </HouseholdCard>
  );
}

const degrees = (n: number, o: HomeViewOptions) =>
  `${new Intl.NumberFormat(o.locale ?? undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n)} °C`;

function RoomSheet({
  w,
  r,
  room,
  simulated,
  now,
  sending,
  onClose,
  onSend,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  room: HomeClimateRoomView | null;
  simulated: boolean;
  now: number;
  sending: boolean;
  onClose: () => void;
  onSend: (label: string, input: ControlInput) => Promise<void>;
  o: HomeViewOptions;
}) {
  const shown = useShownSheet(room);
  const [by, setBy] = useState(0);
  const [minutes, setMinutes] = useState(120);
  useEffect(() => {
    if (!room) return;
    setBy(0);
    setMinutes(120);
  }, [room]);
  const to = shown ? homeClimateTarget(shown.row, by) : null;
  const lengths = shown ? homeClimateTargetLengths(shown.row, now, o) : [];
  const send = (change: { by: number; minutes: number } | null, label: string) => {
    const input = shown ? homeClimateTargetInput(shown.row, change, homeWorkflowRequest()) : null;
    if (input) void onSend(label, input);
  };
  const value = to ? degrees(to.heatC ?? to.coolC ?? 0, o) : '';
  return (
    <HouseholdSheet
      visible={room !== null}
      icon={Thermometer}
      title={shown ? fillWords(r.rooms.sheet, { room: shown.name }) : ''}
      sub={simulated ? w.rehearsal.tag : null}
      close={w.control.cancel}
      onClose={onClose}
      actions={
        <>
          <HouseholdButton label={w.control.cancel} onPress={onClose} grow />
          <HouseholdButton
            label={sending ? w.control.sending : r.rooms.save}
            kind="primary"
            busy={sending}
            disabled={by === 0}
            onPress={() => send({ by, minutes }, r.rooms.save)}
            grow
          />
        </>
      }
    >
      {shown && to ? (
        <View style={{ gap: 6 }} testID="climate-room-sheet">
          {simulated ? <HouseholdText text={r.rooms.simulatedLine} /> : null}
          <PartHeading text={to.heatC !== null ? r.rooms.heat : r.rooms.cool} />
          <HouseholdStepper
            label={to.heatC !== null ? r.rooms.heat : r.rooms.cool}
            value={value}
            lower={r.rooms.cooler}
            higher={r.rooms.warmer}
            onStep={(d) => {
              const next = by + d * HOME_CLIMATE_STEP_C;
              if (homeClimateTarget(shown.row, next)) setBy(next);
            }}
          />
          {to.heatC !== null && to.coolC !== null ? (
            <NoteLine text={`${r.rooms.cool} ${degrees(to.coolC, o)}`} />
          ) : null}
          <PartHeading text={r.rooms.minutes} />
          {lengths.map((l, i) => (
            <ChoiceRow
              key={l.value}
              kind="radio"
              label={l.label}
              checked={minutes === l.value}
              first={i === 0}
              onPress={() => setMinutes(l.value)}
            />
          ))}
          {shown.row.from === 'person' ? (
            <HouseholdActions top={8}>
              <HouseholdButton
                label={r.rooms.back}
                disabled={sending}
                onPress={() => send(null, r.rooms.back)}
              />
            </HouseholdActions>
          ) : null}
        </View>
      ) : null}
    </HouseholdSheet>
  );
}

/* Heating or cooling ---------------------------------------------------------------------------------------------- */

type Want = 'heating' | 'cooling' | null;

/** One floor or set of radiators a block: which way its water runs, or the six steps while it changes over. */
export function ClimateCircuits({
  w,
  r,
  read,
  circuits,
  on,
  sending,
  onChoose,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  read: PartRead;
  circuits: readonly HomeClimateCircuitView[];
  on: boolean;
  sending: boolean;
  onChoose: (circuit: HomeClimateCircuitView, want: Want, label: string) => Promise<boolean>;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const c = r.circuits;
  const [open, setOpen] = useState<HomeClimateCircuitView | null>(null);
  const shown = useShownSheet(open);
  const [want, setWant] = useState<Want>(null);
  const chosen = shown?.choices.find((x) => x.chosen)?.want ?? null;
  return (
    <HouseholdCard title={w.parts.circuits}>
      <View testID="climate-circuits">
        {circuits.some((x) => x.row.changes) ? <NoteLine text={c.lead} /> : null}
        <ReadState w={w} read={read} empty={w.partEmpty.circuits} none={!circuits.length} o={o} />
        {circuits.map((x, i) => (
          <View key={x.key} testID={`climate-circuit-${x.key}`} style={{ paddingBottom: 12, gap: 6 }}>
            <HouseholdRowView
              first={i === 0}
              row={{ glyph: 'gauge', tone: workflowTone(x.tone), title: x.name, detail: x.title, to: null }}
              icon={WavesLadder}
            />
            {x.waits ? <NoteLine text={x.waits} warn /> : null}
            {x.steps ? (
              <View accessibilityLabel={c.steps} style={{ gap: 8, paddingVertical: 4 }}>
                {x.steps.map((step) => {
                  const Icon = step.state === 'done' ? Check : step.state === 'now' ? CircleDot : Circle;
                  const color =
                    step.state === 'done'
                      ? theme.colors.okText
                      : step.state === 'now'
                        ? theme.colors.brand
                        : theme.colors.mut;
                  return (
                    <View
                      key={step.key}
                      accessible
                      accessibilityLabel={`${step.text}, ${c.stepState[step.state]}`}
                      style={{ flexDirection: 'row', gap: 9 }}
                    >
                      <View style={{ paddingTop: 3 }}>
                        <Icon size={16} color={color} strokeWidth={1.9} />
                      </View>
                      <Text
                        size={14.5}
                        weight={step.state === 'now' ? 600 : 400}
                        lh={1.45}
                        color={step.state === 'ahead' ? theme.colors.mut : theme.colors.ink}
                        style={{ flex: 1 }}
                      >
                        {step.text}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : null}
            {x.lines.map((line) => (
              <NoteLine key={line} text={line} />
            ))}
            {x.noChoice ? <NoteLine text={x.noChoice} /> : null}
            {x.choices.length && on ? (
              <HouseholdActions top={4}>
                <HouseholdButton
                  label={c.choose.open}
                  spoken={fillWords(c.choose.openOf, { circuit: x.name })}
                  disabled={sending}
                  onPress={() => {
                    setWant(x.choices.find((k) => k.chosen)?.want ?? null);
                    setOpen(x);
                  }}
                />
              </HouseholdActions>
            ) : null}
          </View>
        ))}
      </View>
      <HouseholdSheet
        visible={open !== null}
        icon={WavesLadder}
        title={shown ? fillWords(c.choose.sheet, { circuit: shown.name }) : ''}
        sub={shown?.row.simulated ? w.rehearsal.tag : null}
        close={w.control.cancel}
        onClose={() => setOpen(null)}
        actions={
          <>
            <HouseholdButton label={w.control.cancel} onPress={() => setOpen(null)} grow />
            <HouseholdButton
              label={sending ? w.control.sending : c.send}
              kind="primary"
              busy={sending}
              disabled={want === chosen}
              onPress={async () => {
                const label = shown?.choices.find((k) => k.want === want)?.label ?? c.choose.title;
                if (shown && (await onChoose(shown, want, label))) setOpen(null);
              }}
              grow
            />
          </>
        }
      >
        {shown ? (
          <View style={{ gap: 6 }} testID="climate-circuit-sheet">
            {shown.row.simulated ? <HouseholdText text={c.simulatedLine} /> : null}
            {shown.choices.map((k, i) => (
              <ChoiceRow
                key={k.want ?? 'auto'}
                kind="radio"
                label={k.label}
                detail={k.want === null ? c.choose.autoLine : null}
                checked={want === k.want}
                first={i === 0}
                onPress={() => setWant(k.want)}
              />
            ))}
            <NoteLine text={c.confirm} />
          </View>
        ) : null}
      </HouseholdSheet>
    </HouseholdCard>
  );
}

/* Water ----------------------------------------------------------------------------------------------------------- */

/**
 * Stop all watering: one press, for everyone, first on the page whatever else could be read. It has a sending of its
 * own, so no other control under way holds it up.
 */
export function WaterStop({
  w,
  r,
  connected,
  sending,
  onStop,
  children,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  connected: boolean;
  sending: boolean;
  onStop: () => void;
  /** What the last press came to. */
  children?: ReactNode;
}) {
  return (
    <View testID="water-stop" style={{ gap: 6 }}>
      <HouseholdButton
        label={sending ? w.control.sending : w.control.action.stopAll}
        kind="primary"
        busy={sending}
        disabled={!connected}
        onPress={onStop}
      />
      <NoteLine text={connected ? r.stop.line : r.stop.offline} />
      {children}
    </View>
  );
}

export function WaterPlan({
  w,
  r,
  read,
  plan,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  read: PartRead;
  plan: readonly HomeWaterPlanView[];
  o: HomeViewOptions;
}) {
  return (
    <HouseholdCard title={w.parts.plan}>
      <ReadState w={w} read={read} empty={w.partEmpty.plan} none={!plan.length} o={o} />
      {plan.map((p, i) => (
        <HouseholdRowView
          key={p.key}
          first={i === 0}
          row={{ glyph: 'gauge', tone: workflowTone(p.tone), title: p.name, detail: p.line, to: null }}
          icon={Clock3}
        />
      ))}
      {plan.some((p) => p.later) ? <NoteLine text={r.plan.later} /> : null}
    </HouseholdCard>
  );
}

/** One place a row: what it does, today against its day limit, how it closes without Home, and its controls. */
export function WaterGarden({
  w,
  r,
  read,
  garden,
  simulated,
  controls,
  drawControls,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  read: PartRead;
  garden: readonly HomeWaterZoneView[];
  simulated: boolean;
  /** What the person may do with each place, by its id, and what a member holds of it. */
  controls: ReadonlyMap<string, { views: readonly HomeWorkflowControlView[]; held: string | null }>;
  drawControls: (views: readonly HomeWorkflowControlView[]) => ReactNode;
  o: HomeViewOptions;
}) {
  return (
    <HouseholdCard title={w.parts.garden}>
      {simulated ? <NoteLine text={r.garden.lead} /> : null}
      <ReadState w={w} read={read} empty={w.partEmpty.garden} none={!garden.length} o={o} />
      {garden.map((z, i) => {
        const mine = controls.get(z.zone);
        return (
          <View
            key={z.key}
            testID={`water-zone-${z.zone}`}
            style={{ paddingBottom: mine?.views.length ? 10 : 0 }}
          >
            <HouseholdRowView
              first={i === 0}
              row={{
                glyph: 'gauge',
                tone: workflowTone(z.tone),
                title: z.name,
                detail: [z.state, z.today, z.last, mine?.held].filter(Boolean).join(' · '),
                to: null,
              }}
              icon={Droplets}
            />
            <NoteLine text={z.limit.text} warn={z.limit.tone === 'warn'} />
            {mine ? drawControls(mine.views) : null}
          </View>
        );
      })}
    </HouseholdCard>
  );
}

/* In the details -------------------------------------------------------------------------------------------------- */

export function ClimateOwners({
  w,
  r,
  read,
  owners,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  read: PartRead;
  owners: readonly HomeClimateOwnerView[];
  o: HomeViewOptions;
}) {
  return (
    <HouseholdCard title={w.parts.owners}>
      <NoteLine text={r.owners.lead} />
      <ReadState w={w} read={read} empty={w.partEmpty.owners} none={!owners.length} o={o} />
      {owners.map((x, i) => (
        <View key={x.key} testID={`climate-owner-${x.key}`}>
          <HouseholdRowView
            first={i === 0}
            row={{ glyph: 'gauge', tone: workflowTone(x.tone), title: x.title, detail: x.line, to: null }}
            icon={x.conflict ? CircleAlert : CircleDot}
          />
          {x.note ? <NoteLine text={x.note} warn={x.conflict} /> : null}
        </View>
      ))}
    </HouseholdCard>
  );
}

export function ClimateCompare({
  w,
  r,
  read,
  compare,
  o,
}: {
  w: HomeWorkflowsWords;
  r: HomeWorkflowReadyWords;
  read: PartRead;
  compare: readonly HomeClimateCompareView[];
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  return (
    <HouseholdCard title={w.parts.compare}>
      <NoteLine text={r.compare.lead} />
      <ReadState w={w} read={read} empty={w.partEmpty.compare} none={!compare.length} o={o} />
      {compare.map((x, i) => (
        <View
          key={x.key}
          accessible
          accessibilityLabel={[x.title, x.line, x.last, x.unknown].filter(Boolean).join(', ')}
          style={{
            flexDirection: 'row',
            gap: 10,
            paddingVertical: 14,
            borderTopWidth: i === 0 ? 0 : 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <HouseholdMark glyph="gauge" icon={Thermometer} tone={workflowTone(x.tone)} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text size={15.5} weight={600} lh={1.4}>
              {x.title}
            </Text>
            {[x.line, x.last, x.unknown].map((line) => (line ? <NoteLine key={line} text={line} /> : null))}
          </View>
        </View>
      ))}
    </HouseholdCard>
  );
}
